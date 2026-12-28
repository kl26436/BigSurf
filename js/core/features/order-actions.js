// Changing a plan that runs in order: rest, skip, reorder, and switching to it
// and back. Each one works from the log and the saved plan, saves, and lets the
// screens know. What a change does is decided in order-view.js.

import { AppState } from '../utils/app-state.js';
import { isOrderPlan, normalizeOrder, orderFromWeekdays } from './plan-days.js';
import { saveOrder, saveWeekPlan, patchOrder, satisfiedDays, weekDates } from './week-plan.js';
import { editOrder, nextFrom, rowsOf, lastDoneInWeek } from './order-view.js';

/** The log, the workouts and the clock: what every change is worked out from. */
export async function orderContext() {
    const { loadAllWorkouts } = await import('../data/data-manager.js');
    return {
        workouts: (await loadAllWorkouts(AppState)) || [],
        templates: AppState.workoutPlans || AppState.templates || [],
        today: AppState.getTodayDateString(),
        nowIso: new Date().toISOString(),
    };
}

/** The weeks running now, which must carry the same days as the plan. */
async function runningProgramId() {
    const { loadPrograms } = await import('./plan.js');
    return (await loadPrograms()).find(p => p.active === true)?.id || null;
}

async function changed(ok) {
    if (!ok) return false;
    AppState._activeProgram = undefined;
    const { clearPlanCache } = await import('./plan.js');
    clearPlanCache();
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('bigsurf:data-changed', { detail: { what: 'plan', why: 'order' } }));
    return true;
}

/** Hold today's place for a day, or take that back. */
export async function restToday(on = true) {
    return changed(await patchOrder({ restedOn: on ? AppState.getTodayDateString() : null }));
}

/** Pass over a workout this time round. Resolves to the skip, for undo. */
export async function skipWorkout(templateId) {
    const skip = { id: templateId, date: AppState.getTodayDateString(), at: new Date().toISOString() };
    const ok = await patchOrder({ skips: [...(AppState._weekPlan?.skips || []), skip] });
    return (await changed(ok)) ? skip : null;
}

export async function undoSkip(skip) {
    return changed(await patchOrder({ skips: (AppState._weekPlan?.skips || []).filter(s => s.at !== skip.at || s.id !== skip.id) }));
}

/** Carry on from another day in the order. */
export async function makeNext(index) {
    if (!isOrderPlan(AppState._weekPlan)) return false;
    return changed(await saveOrder(nextFrom(AppState._weekPlan, index, await orderContext())));
}

/** Undo: the order exactly as it was. */
export async function putBack(plan) {
    return changed(await saveOrder(plan, { programId: await runningProgramId() }));
}

/** Save the editor's rows (`{ v, from }`), keeping the place. */
export async function saveRows(rows) {
    const plan = AppState._weekPlan;
    if (!isOrderPlan(plan)) return false;
    const ctx = await orderContext();
    if (!normalizeOrder(rows.map(r => r.v), ctx.templates.map(t => t.id)).ok) return false;
    return changed(await saveOrder(editOrder(plan, rows, ctx), { programId: await runningProgramId() }));
}

/** A weekday plan as an order, starting at whatever is due. Pure but for the clock and the log. */
export async function orderFromDays(days) {
    const ctx = await orderContext();
    const monday = weekDates().mon;
    const week = ctx.workouts.filter(w => w.completedAt && !w.cancelledAt && w.date >= monday && w.date <= ctx.today);
    return orderFromWeekdays({ days }, { satisfied: satisfiedDays({ days }, week, ctx.templates), today: ctx.today, nowIso: ctx.nowIso, last: lastDoneInWeek(days, week, ctx.templates) });
}

export async function followInOrder(days) {
    return changed(await saveOrder(await orderFromDays(days), { programId: await runningProgramId() }));
}

/** Fixed days instead of the order: the one change that may replace it. */
export async function sameDaysEveryWeek(days, restDays) {
    return changed(await saveWeekPlan(days, restDays, { replaceOrder: true, programId: await runningProgramId() }));
}

/**
 * A saved workout was deleted or archived: take it out of the order too, or
 * the plan would wait for it for ever.
 * @returns {Promise<boolean>} true when it was in the plan and is out now
 */
export async function dropFromOrder(templateId) {
    if (AppState._weekPlan === undefined) await (await import('./week-plan.js')).loadWeekPlan();
    const plan = AppState._weekPlan;
    if (!isOrderPlan(plan) || !plan.order.includes(templateId)) return false;
    const rows = rowsOf(plan.order).filter(r => r.v !== templateId);
    if (!rows.some(r => r.v !== 'rest')) return sameDaysEveryWeek({}, []);
    return changed(await saveOrder(editOrder(plan, rows, await orderContext()), { programId: await runningProgramId() }));
}

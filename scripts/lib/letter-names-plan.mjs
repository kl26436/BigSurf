// Pure planner for scripts/rename-letter-names.mjs. No I/O.
//
// Workouts the app made for a plan before Dec 30, 2026 are called "Push A" or
// "Lower B". This works out the names the app gives those days now. Only a
// workout the app made (its id starts with "plan_") with exactly the name the
// app gave it: one somebody renamed is left alone, and so are logged workouts.

// The server's copies: plain Node can't read the app's own files as modules.
import names from '../../functions/workout-names.js';
import planDays from '../../functions/plan-days.js';

const { LETTERED, freeName, withDayNames } = names;
const { planTemplateIds } = planDays;

/**
 * @param {{workoutTemplates: Array<{id, data}>, preferences: Array<{id, data}>}} data
 * @returns {{changes: Array<{col, id, path: string[], before, after}>, renamed: Array<{id, was, now, running: boolean}>}}
 */
export function planLetterNames({ workoutTemplates = [], preferences = [] }) {
    const running = new Set(planTemplateIds(preferences.find(p => p.id === 'weekPlan')?.data));
    const mine = workoutTemplates.filter(t => t.id.startsWith('plan_') && LETTERED.includes(t.data.name));
    // One that's put away isn't in anybody's list, so its name is free.
    const taken = workoutTemplates.filter(t => !mine.includes(t) && t.data.archived !== true).map(t => t.data.name);
    const planOf = (t) => t.id.split('_').slice(0, 2).join('_');
    // The plan they're on picks first, so an older one never takes a name from it.
    const plans = [...new Set(mine.map(planOf))].sort((a, b) => Number(mine.some(t => planOf(t) === b && running.has(t.id))) - Number(mine.some(t => planOf(t) === a && running.has(t.id))));
    const changes = [];
    const renamed = [];
    for (const plan of plans) {
        // Every day of that plan goes in, so no two of them end up the same.
        const days = workoutTemplates.filter(t => planOf(t) === plan).map(t => ({ key: t.id, name: t.data.name, exercises: t.data.exercises || [] }));
        for (const d of withDayNames({ days }).days.filter(x => x.base)) {
            const t = mine.find(x => x.id === d.key);
            const now = freeName(d.name, d.exercises, taken);
            taken.push(now);
            renamed.push({ id: t.id, was: t.data.name, now, running: running.has(t.id) });
            changes.push({ col: 'workoutTemplates', id: t.id, path: ['name'], before: t.data.name, after: now });
            if (d.category && !t.data.category) changes.push({ col: 'workoutTemplates', id: t.id, path: ['category'], before: null, after: d.category });
        }
    }
    return { changes, renamed };
}

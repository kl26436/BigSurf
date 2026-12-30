// What importing a backup writes. Pure: the file and what the account already
// has go in, the documents to add come out. It only ever adds what's missing.
//
// A plan is all or nothing: its days, weeks and settings only make sense
// together, so an account that has one keeps it and the file's is left out.

import { planTemplateIds } from '../features/plan-days.js';

/** Added one document at a time, by id. */
const PLAIN = [
    'equipment', 'locations', 'customExercises', 'exerciseOverrides', 'hiddenExercises',
    'workoutTemplates', 'templates', 'workouts', 'measurements', 'dexa', 'goals', 'events',
    'reportCards', 'coachHistory', 'coachAdvice', 'coachOverrides',
];
/** The plan's own records. preferences/weekPlan goes with them. */
const PLAN = ['planChanges', 'planBefore', 'programs', 'plan'];
/** The app knows these by name, so a second one under another id is a duplicate. */
const BY_NAME = ['locations', 'customExercises'];

/**
 * In the file, but not brought back, with the reason. Every exported
 * collection is either here or restored (import-backup.test.js checks).
 */
export const NOT_RESTORED = {
    stats: 'Records are worked out again from the workouts.',
    planDrafts: 'Plans that were only looked at.',
    meta: 'When the server last wrote.',
    integrations: 'The file has no passwords or keys, so Withings has to be connected again.',
    push_subscriptions: 'Belongs to one phone.',
    device_tokens: 'Belongs to one phone.',
    machinePhotos: 'A photo is only shared from the gym it was taken at, and a file can\'t say where that was.',
    agreements: 'Agreeing is something a person does, not a file.',
};
export const RESTORED = [...PLAIN, ...PLAN, 'preferences'];

/** About this week, or upkeep already done on the old account's data. */
const NEVER_SETTINGS = [
    'manualDeload', 'weekOverride', 'reportCardSeen',
    'equipmentMigrationV2', 'equipmentMigrationV3', 'schemaV3Checked', 'equipmentBaseWeightChecked',
];

/** As many things as the coach remembers (functions/coach-memory.js). */
const MAX_FACTS = 40;

const isEmpty = (v) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
const nameKey = (data) => (typeof data?.name === 'string' ? data.name.trim().toLowerCase() : '');
/** An id from a file: a slash would write somewhere else entirely. */
const usableId = (id) => typeof id === 'string' && id !== '' && id !== '.' && id !== '..' && !id.includes('/') && !/^__.*__$/.test(id);

const weekPlanIsSet = (w) => w?.mode === 'order' || planTemplateIds(w).length > 0
    || Object.values(w?.days || {}).some(Boolean) || Boolean(w?.restDays?.length);

/** Has this account anything of a plan that a restored one would replace or mix with? */
export function hasPlan({ plan = [], programs = [], preferences = [] } = {}) {
    return plan.length > 0 || programs.some(p => p.data?.active === true)
        || weekPlanIsSet(preferences.find(p => p.id === 'weekPlan')?.data);
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The file's settings the account has no answer for. Saving one setting saves
 * every default with it, so in an account nobody has trained in yet, a setting
 * still on its default counts as never chosen. Elsewhere a value is a value.
 */
function settingsToAdd(from, now, { fresh, defaults }) {
    const stored = now || {};
    // Setup asks for the unit, so lbs there is an answer and not a default.
    const takesUnit = fresh && !stored.hasCompletedOnboarding;
    const unit = (takesUnit && from.weightUnit) || stored.weightUnit || defaults.weightUnit;
    return Object.fromEntries(Object.entries(from).filter(([k, v]) => {
        if (NEVER_SETTINGS.includes(k) || isEmpty(v) || same(v, stored[k])) return false;
        if (k === 'weightUnit') return takesUnit;
        // Saved as a bare number in the account's unit: 180 lb must not become 180 kg.
        if (k === 'bodyWeightGoal' && from.weightUnit !== unit) return false;
        return isEmpty(stored[k]) || (fresh && same(stored[k], defaults[k]));
    }));
}

/** Items of the file's list that aren't in the account's, on the end of it. */
function joined(from, now, keyOf) {
    const have = new Set((now || []).map(keyOf));
    const added = (from || []).filter(x => x && !have.has(keyOf(x)));
    return added.length ? [...(now || []), ...added] : null;
}

function preferenceWrites(file, now, opts) {
    const read = (docs, id) => docs.find(d => d.id === id)?.data || null;
    const writes = [];
    const add = (id, data) => { if (data && Object.keys(data).length) writes.push({ collection: 'preferences', id, data, merge: true }); };

    const settings = read(file, 'settings');
    if (settings) add('settings', settingsToAdd(settings, read(now, 'settings'), opts));

    const favorites = joined(read(file, 'favorites')?.exercises, read(now, 'favorites')?.exercises, x => x);
    if (favorites) add('favorites', { exercises: favorites });

    const facts = joined(read(file, 'coachMemory')?.facts, read(now, 'coachMemory')?.facts, f => String(f.text || '').trim().toLowerCase());
    if (facts) add('coachMemory', { facts: facts.slice(0, Math.max(MAX_FACTS, read(now, 'coachMemory')?.facts?.length || 0)) });
    return writes;
}

/**
 * @param {Object<string, Array<{docId:string|null, data:object}>>} file - normalizeImportData().collections
 * @param {Object<string, Array<{id:string, data:object}>>} account - the same collections as they are now
 * @param {{newId: (collection:string, data:object) => string, defaults: object}} opts - newId: for a file
 *   old enough to have no ids. defaults: the settings an untouched account has
 * @returns {{writes: Array<{collection:string, id:string, data:object, merge?:boolean}>,
 *   planWrites: Array, added: Object<string, number>, skipped: number, keptPlan: boolean, archived: number}}
 *   planWrites go last and in one batch, so an import cut short never leaves half a plan
 */
export function planImport(file, account, { newId, defaults = {} }) {
    const added = {};
    let skipped = 0;
    const missingFrom = (collection) => {
        const now = account[collection] || [];
        const ids = new Set(now.map(d => d.id));
        const names = new Set(BY_NAME.includes(collection) ? now.map(d => nameKey(d.data)).filter(Boolean) : []);
        const out = [];
        for (const { docId, data } of file[collection] || []) {
            const id = docId ?? newId(collection, data);
            if (!usableId(id) || ids.has(id) || names.has(nameKey(data))) { skipped++; continue; }
            ids.add(id);
            out.push({ collection, id, data });
        }
        if (out.length) added[collection] = out.length;
        return out;
    };

    const fileWeek = (file.preferences || []).find(p => p.docId === 'weekPlan')?.data || null;
    const fileHasPlan = Boolean(file.plan?.length || file.programs?.length || weekPlanIsSet(fileWeek));
    const keptPlan = fileHasPlan && hasPlan(account);

    // The other plan's workouts are what its logged sessions point at, so they
    // come along, but not among the workouts of the plan that stays.
    const inUse = new Set(planTemplateIds(account.preferences?.find(p => p.id === 'weekPlan')?.data));
    const setAside = (w) => keptPlan && w.collection === 'workoutTemplates' && w.data.planOwned && !w.data.archived && !inUse.has(w.id);
    let archived = 0;
    const plain = PLAIN.flatMap(missingFrom).map((w) => {
        if (!setAside(w)) return w;
        archived++;
        return { ...w, data: { ...w.data, archived: true } };
    });
    const preferences = preferenceWrites((file.preferences || []).map(p => ({ id: p.docId, data: p.data })), account.preferences || [], { fresh: !account.workouts?.length, defaults });
    if (preferences.length) added.preferences = preferences.length;
    // First: whether an account counts as new depends on it having no workouts,
    // and an import cut short has to find the same answer the second time.
    const writes = [...preferences, ...plain];

    let planWrites = [];
    if (fileHasPlan && !keptPlan) {
        const [changes, ...rest] = PLAN.map(missingFrom);
        writes.push(...changes); // a week each, and nothing reads them without the plan
        planWrites = rest.flat();
        if (weekPlanIsSet(fileWeek)) planWrites.push({ collection: 'preferences', id: 'weekPlan', data: fileWeek });
        if (planWrites.length) added.plan = 1;
    }
    return { writes, planWrites, added, skipped, keptPlan, archived };
}

const WORDS = {
    workouts: ['workout', 'workouts'], workoutTemplates: ['saved workout', 'saved workouts'],
    equipment: ['machine', 'machines'], locations: ['gym', 'gyms'],
    customExercises: ['exercise you added', 'exercises you added'],
    measurements: ['weigh-in', 'weigh-ins'], dexa: ['body scan', 'body scans'],
    goals: ['goal', 'goals'], events: ['date', 'dates'], coachHistory: ['coach chat', 'coach chats'],
};

/** "312 workouts, 14 saved workouts, 3 goals, your plan and your preferences", or ''. */
export function countsInWords(counts, { except = [] } = {}) {
    const parts = Object.entries(WORDS).filter(([k]) => counts[k] > 0 && !except.includes(k))
        .map(([k, [one, many]]) => `${counts[k]} ${counts[k] === 1 ? one : many}`);
    if (counts.plan) parts.push('your plan');
    if (counts.preferences) parts.push('your preferences');
    return parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

/** What a file holds, for countsInWords. */
export function fileCounts(file) {
    const counts = Object.fromEntries(Object.entries(file).map(([k, list]) => [k, list.length]));
    counts.plan = file.plan?.length || file.programs?.length
        || weekPlanIsSet((file.preferences || []).find(p => p.docId === 'weekPlan')?.data) ? 1 : 0;
    counts.preferences = (file.preferences || []).some(p => ['settings', 'favorites', 'coachMemory'].includes(p.docId)) ? 1 : 0;
    return counts;
}

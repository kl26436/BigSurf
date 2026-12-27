// Pure planner for scripts/fix-default-videos.mjs. No I/O — the CLI reads
// Firestore, this decides what would change, and tests exercise it directly.
//
// A video is only replaced when BOTH the exercise name and the current link
// match a row in default-video-fixes.json. The link alone isn't enough (some
// of the old links are right for a different exercise), and the name alone
// would overwrite a video the user picked themselves.

const norm = (s) => String(s || '').trim().toLowerCase();
const keyOf = (name, video) => `${norm(name)}|${String(video || '').trim()}`;

/**
 * @param {object} args
 * @param {Array<{name, from, to}>} args.fixes - default-video-fixes.json
 * @param {Array<{id, name, video}>} [args.defaults] - Firestore `exercises` docs
 * @param {Array<{id, name, video}>} [args.overrides] - users/{uid}/exerciseOverrides docs
 * @param {Array<{id, name, exercises}>} [args.templates] - users/{uid}/workoutTemplates docs
 * @returns {{defaults: Array, overrides: Array, templates: Array, leftover: Array}}
 *   leftover = docs and saved rows that carry a replaced link under a name we
 *   don't have a fix for. They're listed for a human, never written.
 */
export function planVideoFixes({ fixes = [], defaults = [], overrides = [], templates = [] } = {}) {
    const want = new Map(fixes.map(f => [keyOf(f.name, f.from), f.to]));
    const oldLinks = new Set(fixes.map(f => f.from));
    const target = (doc) => want.get(keyOf(doc.name, doc.video)) || want.get(keyOf(doc.machine, doc.video));

    const plan = (docs) => docs
        .filter(target)
        .map(d => ({ id: d.id, name: d.name || d.machine, from: d.video, to: target(d) }));

    const templateRows = [];
    for (const t of templates) {
        (Array.isArray(t.exercises) ? t.exercises : []).forEach((row, idx) => {
            const to = row && target(row);
            if (to) templateRows.push({ templateId: t.id, template: t.name || t.id, idx, name: row.name || row.machine, from: row.video, to });
        });
    }

    const isLeftover = (d) => d && oldLinks.has(d.video) && !target(d);
    const leftover = [...defaults, ...overrides]
        .filter(isLeftover)
        .map(d => ({ id: d.id, name: d.name || d.machine, video: d.video }));
    for (const t of templates) {
        for (const row of (Array.isArray(t.exercises) ? t.exercises : []).filter(isLeftover)) {
            leftover.push({ id: t.id, name: row.name || row.machine, video: row.video, template: t.name || t.id });
        }
    }

    return { defaults: plan(defaults), overrides: plan(overrides), templates: templateRows, leftover };
}

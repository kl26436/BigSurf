// GENERATED MIRROR of js/core/features/needs-line.js — do not edit here.
// Edit the client module, then run: node scripts/sync-mirror.mjs js/core/features/needs-line.js <this file>

// "1 person, 2 photos": what's waiting for the owner, in words. Pure, and copied
// to functions/ for the daily alert, so the app and the alert say the same.

const KINDS = [
    ['people', 'person', 'people'],
    ['photos', 'photo', 'photos'],
    ['gyms', 'gym', 'gyms'],
    ['machines', 'machine question', 'machine questions'],
    ['reports', 'report', 'reports'],
];

/** @param {{people?: number, photos?: number, gyms?: number, machines?: number, reports?: number}} counts */
const needsTotal = (counts) => KINDS.reduce((sum, [kind]) => sum + (counts?.[kind] || 0), 0);

/** @returns {string} '' when nothing waits */
const needsLine = (counts) => KINDS.filter(([kind]) => counts?.[kind] > 0)
    .map(([kind, one, more]) => `${counts[kind]} ${counts[kind] === 1 ? one : more}`).join(', ');

module.exports = { needsTotal, needsLine };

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
export const needsTotal = (counts) => KINDS.reduce((sum, [kind]) => sum + (counts?.[kind] || 0), 0);

/** @returns {string} '' when nothing waits */
export const needsLine = (counts) => KINDS.filter(([kind]) => counts?.[kind] > 0)
    .map(([kind, one, more]) => `${counts[kind]} ${counts[kind] === 1 ? one : more}`).join(', ');

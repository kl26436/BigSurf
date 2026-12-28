// The two Firebase projects, and which one a command is about to touch.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const LIVE = 'workout-tracker-b94b6';
export const LIVE_URL = 'https://bigsurf.fit';
export const ROOT = fileURLToPath(new URL('../..', import.meta.url));

/** The test copy's project id from .firebaserc, or null before it's connected. */
export function testProject(rcFile = new URL('../../.firebaserc', import.meta.url)) {
    if (!existsSync(rcFile)) return null;
    return JSON.parse(readFileSync(rcFile, 'utf8')).projects?.test || null;
}

/** The project a service-account key belongs to. */
export function projectOfKey(file) {
    const id = JSON.parse(readFileSync(file, 'utf8')).project_id;
    if (!id) throw new Error(`${file} isn't a service-account key (no project_id).`);
    return id;
}

/**
 * The project a data script works on: the one its key is for. So a script can be
 * tried on the test copy first, by pointing GOOGLE_APPLICATION_CREDENTIALS at the
 * test key. Without a readable key it's live, and Google refuses a wrong one.
 */
export function projectFromKey(file = process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    let id = LIVE;
    try { if (file) id = projectOfKey(file); } catch { /* the Admin SDK explains a bad key better */ }
    console.log(id === LIVE ? 'Project: LIVE' : `Project: ${id} (not live)`);
    return id;
}

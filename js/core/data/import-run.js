// Runs a backup import: reads what the account has, asks import-plan.js what's
// missing, and writes only that.

import { db, doc, collection, getDocsFromServer, writeBatch } from './firebase-config.js';
import { AppState } from '../utils/app-state.js';
import { planImport, countsInWords, RESTORED } from './import-plan.js';

// Firestore takes 500 writes or 10 MB at once; coach chats can be long.
const BATCH_DOCS = 200;
const BATCH_CHARS = 2_000_000;

const rand = () => Math.random().toString(36).slice(2, 6);
/** For a file old enough to have no ids. A machine or saved workout gets its name, so a second import finds it. */
const newId = (name, data) => (name === 'workouts'
    ? `${data.date}_${Date.now()}_${rand()}`
    : String(data.name || '').replace(/[^a-zA-Z0-9]/g, '_') || `${name}_${Date.now()}_${rand()}`);

function inBatches(writes) {
    const batches = [];
    let size = Infinity;
    for (const w of writes) {
        const chars = JSON.stringify(w.data).length;
        if (size + chars > BATCH_CHARS || batches.at(-1).length >= BATCH_DOCS) {
            batches.push([]);
            size = 0;
        }
        batches.at(-1).push(w);
        size += chars;
    }
    return batches;
}

/**
 * @param {Object<string, Array<{docId:string|null, data:object}>>} file - normalizeImportData().collections
 * @returns {Promise<{words: string, keptPlan: boolean, archived: number, queued: boolean}>} words: what was added, '' for nothing.
 *   archived: workouts of the file's plan put with the archived ones. queued: some of it is saved here but hasn't reached the server.
 * @throws when the account can't be read (nothing written) or a write is refused
 */
export async function importBackup(file) {
    const { uid } = AppState.currentUser;
    const { DEFAULT_SETTINGS } = await import('../ui/settings-ui.js');
    // All of it, or none: a collection that couldn't be read would look empty.
    const snaps = await Promise.all(RESTORED.map(name => getDocsFromServer(collection(db, 'users', uid, name))));
    const account = Object.fromEntries(RESTORED.map((name, i) => [name, snaps[i].docs.map(d => ({ id: d.id, data: d.data() }))]));

    const { writes, planWrites, added, keptPlan, archived } = planImport(file, account, { newId, defaults: DEFAULT_SETTINGS });

    let queued = false;
    for (const group of [...inBatches(writes), planWrites]) {
        if (!group.length) continue;
        if (AppState.currentUser?.uid !== uid) throw new Error('Signed out during the import');
        const batch = writeBatch(db);
        for (const w of group) {
            const ref = doc(db, 'users', uid, w.collection, w.id);
            if (w.merge) batch.set(ref, w.data, { merge: true });
            else batch.set(ref, w.data);
        }
        if (await batch.commit() === 'queued') queued = true;
        // A setting changed before the page reloads saves all of them, so the
        // ones on this page have to be the restored ones.
        const settings = group.find(w => w.collection === 'preferences' && w.id === 'settings');
        if (settings) Object.assign(AppState.settings ||= {}, settings.data);
    }

    if (added.workouts) {
        const { historyChanged } = await import('./data-manager.js');
        await historyChanged(AppState);
        const { refreshRecords } = await import('../features/pr-tracker.js');
        await refreshRecords();
    }
    // Small things with no words of their own still have to show up after a reload.
    const words = countsInWords(added) || (writes.length + planWrites.length ? 'a few small things' : '');
    return { words, keptPlan, archived, queued };
}

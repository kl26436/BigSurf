// What waits for the owner's answer: who wants to join, photos, gyms, machine
// questions and problem reports. ui/needs-you-ui.js shows it, and
// functions/needs-you.js counts the same things for the daily alert.

import { AppState } from '../utils/app-state.js';
import { Config } from '../utils/config.js';
import { REPORT_KIND } from '../features/problem-reports.js';

/** The owner: everything. firestore.rules and the functions are what keep others out. */
export const isTheOwner = () => !!AppState.currentUser && AppState.currentUser.uid === Config.ADMIN_UID;

/** The owner, or someone the owner picked under People: they answer photos, gyms and machines. */
export const canApprove = () => isTheOwner() || (!!AppState.currentUser && AppState.approver === true);

/** Counting and loading ask the same questions, so the number is always what the list shows. */
function questions({ db, collection, query, where }) {
    const from = (name, ...asks) => query(collection(db, name), ...asks.map((a) => where(...a)));
    return {
        people: from('access', ['status', '==', 'waiting']),
        ...(Config.SHARED_GYMS_ENABLED ? {
            photos: from('gymPhotos', ['state', 'in', ['reported', 'waiting']]),
            gyms: from('catalogSuggestions', ['kind', '==', 'gym'], ['status', '==', 'waiting']),
            machines: from('catalogSuggestions', ['kind', 'in', ['dispute', 'same']]),
        } : {}),
        ...(Config.PROBLEM_REPORTS_ENABLED ? { reports: from('errorLogs', ['kind', '==', REPORT_KIND], ['open', '==', true]) } : {}),
    };
}

const each = async (asks, read) => Object.fromEntries(await Promise.all(Object.entries(asks).map(async ([kind, ask]) => [kind, await read(ask)])));

/** An approver's list comes from the server, without whose photo or gym it is. */
const askServer = async ({ functions, httpsCallable }, ask) => (await httpsCallable(functions, 'approverNeeds')(ask)).data;

/** How many of each. Counted on the server, so no pictures come down for a number. */
export async function countNeeds() {
    const fs = await import('./firebase-config.js');
    if (!isTheOwner()) return (await askServer(fs, { count: true })).counts;
    return each(questions(fs), async (ask) => (await fs.getCountFromServer(ask)).data().count);
}

/** Everything that waits, with the names of the gyms the photos are from. */
export async function loadNeeds() {
    const fs = await import('./firebase-config.js');
    if (!isTheOwner()) return { people: [], reports: [], ...await askServer(fs, {}) };
    const needs = { people: [], photos: [], gyms: [], machines: [], reports: [], ...await each(questions(fs), async (ask) => (await fs.getDocs(ask)).docs.map((d) => ({ ...d.data(), id: d.id }))) };
    const ids = [...new Set(needs.photos.map((p) => p.gymId))];
    const names = await Promise.all(ids.map(async (id) => [id, (await fs.getDoc(fs.doc(fs.db, 'sharedGyms', id))).data()?.name]));
    return { ...needs, gymNames: Object.fromEntries(names) };
}

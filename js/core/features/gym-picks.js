// "From now on" at one gym: writes what machine-switch.js worked out into the
// saved workout. The row is read again first and found by name, since the
// workout may have been edited since the finish screen was drawn.

import { AppState } from '../utils/app-state.js';
import { setRowEquipment } from '../data/equipment-row.js';
import { rowName } from './exercise-pool.js';
import { usualGym } from './gym-profile.js';
import { otherGyms, pickAtGym, withGymEntry } from './machine-switch.js';
import { changeNow, readRows, undoWeekChange, writeRows } from './plan-changes.js';

const lc = (s) => String(s || '').trim().toLowerCase();
const gymIdOf = (name) => (AppState._cachedLocations || []).find((l) => l.name === name)?.id || null;

/** The one row with this name, or -1 when it's gone or there are two. */
function placeOf(rows, name) {
    const hits = (rows || []).flatMap((r, i) => (lc(rowName(r)) === lc(name) ? [i] : []));
    return hits.length === 1 ? hits[0] : -1;
}

/** Change one row by name. Returns what puts it back, or null when it isn't there. */
async function changeRow(templateId, name, change) {
    const rows = await readRows(templateId);
    const at = placeOf(rows, name);
    if (at < 0) return null;
    const before = rows[at];
    const next = change(before);
    await writeRows(templateId, rows.map((r, i) => (i === at ? next : r)));
    return async () => {
        const now = await readRows(templateId);
        const back = placeOf(now, rowName(next));
        if (back < 0) return false;
        await writeRows(templateId, now.map((r, i) => (i === back ? before : r)));
        return true;
    };
}

const entryFor = ({ name, equipment, equipmentId }) => ({ name, equipment: equipment || null, equipmentId: equipmentId || null });

/** `row` takes the place of `old`, and these gyms keep what `old` was there. */
export function keepAt(old, row, gyms) {
    const had = entryFor({ name: rowName(old), equipment: old.equipment, equipmentId: old.equipmentId });
    let next = { ...row };
    delete next.atGyms;
    for (const gym of gyms) {
        const at = { gym, gymId: gymIdOf(gym) };
        next = withGymEntry(next, at, entryFor(pickAtGym(old, at.gym, at.gymId) || had));
    }
    return next;
}

/**
 * Do this switch at this gym from now on. At the gym they usually train at, or
 * their only one, the plan itself changes, and other gyms keep what it had.
 * @param {string} templateId
 * @param {{planned: string, from: {name, id}, to: {name, equipment, equipmentId}}} sw - from switchesIn()
 * @param {{gym: string|null, workouts?: Array}} at
 * @returns {Promise<{undo: () => Promise<boolean>}|null>} null when the exercise isn't in the workout any more
 */
export async function useFromNowOn(templateId, sw, { gym, workouts = [] }) {
    const today = AppState.getTodayDateString();
    const others = gym ? otherGyms(workouts, gym, { today }) : [];
    const here = { gym, gymId: gymIdOf(gym) };
    if (others.length && lc(usualGym(workouts, { today })) !== lc(gym)) {
        const undo = await changeRow(templateId, sw.planned, (row) => withGymEntry(row, here, entryFor(sw.to)));
        return undo && { undo };
    }

    const rows = await readRows(templateId);
    const old = rows?.[placeOf(rows, sw.planned)];
    if (!old) return null;
    const keepElsewhere = (row) => keepAt(old, row, others);
    if (lc(sw.to.name) === lc(sw.planned)) {
        const undo = await changeRow(templateId, sw.planned, (row) => keepElsewhere(
            setRowEquipment(row, { name: sw.to.equipment, id: sw.to.equipmentId }, AppState._cachedEquipment || [])));
        return undo && { undo };
    }
    const done = await changeNow(templateId, sw.planned, sw.to, { code: 'picked', why: 'you switched machines', main: old.role === 'primary' });
    if (!done) return null;
    await changeRow(templateId, sw.to.name, keepElsewhere);
    return { undo: async () => (await undoWeekChange(done.week, done.change, { hold: false })).undone > 0 };
}

/** They said it was just for today, so this switch isn't asked about again. */
export function justToday(templateId, sw, { gym }) {
    const gymId = gymIdOf(gym);
    return changeRow(templateId, sw.planned, (row) => {
        const pick = pickAtGym(row, gym, gymId);
        return withGymEntry(row, { gym, gymId }, { ...(pick ? entryFor(pick) : {}), justToday: entryFor(sw.to) });
    });
}

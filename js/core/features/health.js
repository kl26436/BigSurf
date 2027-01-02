// What goes to Apple Health and comes from it, as plain rules: times, what to fix there, weigh-ins, the words - core/features/health.js

import { formatRelative } from '../utils/date-helpers.js';
import { HEALTH } from './body-stats.js';

const MIN = 60_000;
const FORGOT_MS = 30 * MIN; // this long after the last set, Finish was forgotten
const ms = (iso) => { const t = Date.parse(iso || ''); return Number.isFinite(t) ? t : null; };

/** When the last set was ticked, or null for a workout from before sets had a time. */
export function lastSetAt(workout) {
    const times = Object.values(workout?.exercises || {}).flatMap((e) => (e?.sets || []).map((s) => (s?.completed ? ms(s.doneAt) : null))).filter(Boolean);
    return times.length ? Math.max(...times) : null;
}

/**
 * Finish was pressed long after the last set: when it really ended, and what was
 * pressed in case they were still there. Null for a normal finish.
 * @returns {{ended: {completedAt, totalDuration}, pressed: {completedAt, totalDuration}}|null}
 */
export function forgottenFinish(workout, startedAt) {
    const pressed = ms(workout?.completedAt);
    const last = lastSetAt(workout);
    if (!pressed || !last || !(last > startedAt) || pressed - last <= FORGOT_MS) return null;
    const ended = last + 2 * MIN;
    return {
        ended: { completedAt: new Date(ended).toISOString(), totalDuration: Math.floor((ended - startedAt) / 1000) },
        pressed: { completedAt: workout.completedAt, totalDuration: workout.totalDuration },
    };
}

/**
 * From when to when it was, in milliseconds, or null when it can't be said. Apple wants
 * nothing untrue in Health: a workout nobody ended stops shortly after its last set.
 * @param {object} workout
 * @param {Array<{kind, startsAt}>} [others] - what other apps saved: stairs started on the
 *   watch after the last set end ours, so that time isn't counted twice
 */
export function healthTimes(workout, others = []) {
    const startsAt = ms(workout?.startedAt);
    let endsAt = ms(workout?.completedAt);
    if (!startsAt || !endsAt || workout.cancelledAt || workout.isManual) return null;
    const last = lastSetAt(workout);
    if (last && last > startsAt) {
        const next = Math.min(...others.filter((o) => o.kind !== 'strength' && o.startsAt > last).map((o) => o.startsAt));
        if (next < endsAt) endsAt = next;
        if (endsAt - last > FORGOT_MS) endsAt = last + 2 * MIN;
    }
    return endsAt > startsAt ? { startsAt, endsAt } : null;
}

/**
 * What to change in Health so it matches the history.
 * @param {Array<{id, version, startsAt, endsAt}>} inHealth - ours, for this account
 * @param {object[]} workouts - the history
 * @param {{now: number, running?: string|null, others?: object[]}} about - others: see healthTimes
 * @returns {{missing: string[], replace: object[], save: object[], confirm: string[]}}
 *   missing: in Health, not in the history that was read. Make sure it's really gone before removing it.
 */
export function healthFixes(inHealth, workouts, { now, running = null, others = [] }) {
    const idOf = (w) => w.workoutId || w.docId || w.id;
    const byId = new Map(workouts.map((w) => [idOf(w), w]));
    const there = new Set(inHealth.map((h) => h.id));
    const out = { missing: [], replace: [], save: [], confirm: [] };
    for (const h of inHealth) {
        if (h.id === running) continue;
        const w = byId.get(h.id);
        if (!w || w.cancelledAt) { out.missing.push(h.id); continue; }
        const at = healthTimes(w, others);
        if (at && (Math.abs(at.startsAt - h.startsAt) > MIN || Math.abs(at.endsAt - h.endsAt) > MIN)) out.replace.push({ id: h.id, version: h.version + 1, ...at });
        if (w.health === 'on') out.confirm.push(h.id);
    }
    for (const w of workouts) {
        // Once saved it isn't put back: they may have deleted it in Health.
        if (w.health !== 'on' || there.has(idOf(w)) || idOf(w) === running) continue;
        const at = healthTimes(w, others);
        if (at && now - at.endsAt < 14 * 24 * 60 * MIN) out.save.push({ id: idOf(w), version: 1, ...at });
    }
    return out;
}

const localDay = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export const weighInId = (uuid) => `health_${uuid}`;

/**
 * Weigh-ins from Health, as they're saved: the last one of each day.
 * @param {Array<{id, at: number, kg: number, from: string}>} samples - from: the app that wrote it
 * @param {{unit: string, withings: boolean}} how - withings: it brings its own in already
 */
export function weighInsToSave(samples, { unit, withings }) {
    const days = new Map();
    for (const s of samples) {
        if (!(s.kg > 0) || (withings && /withings/i.test(s.from || ''))) continue;
        const day = localDay(s.at);
        if (!(days.get(day)?.at >= s.at)) days.set(day, s);
    }
    return [...days].map(([date, s]) => ({
        id: weighInId(s.id),
        doc: {
            date, weight: Math.round((unit === 'kg' ? s.kg : s.kg * 2.2046226) * 10) / 10, unit: unit === 'kg' ? 'kg' : 'lbs',
            bodyFat: null, notes: '', measurements: null, timestamp: new Date(s.at).toISOString(), source: HEALTH,
        },
    }));
}

/**
 * The newest reading during a workout. A watch hands its readings to the phone in
 * bursts, so the last one stays up, marked as old, instead of coming and going.
 * @returns {{bpm: number, old: boolean, ago: string}|null}
 */
export function heartNow({ bpm, at } = {}, now = Date.now()) {
    const age = now - at;
    if (!bpm || !(age < 5 * MIN)) return null;
    return { bpm, old: age > MIN / 2, ago: age >= MIN ? formatRelative(at, { dense: true, now: new Date(now) }) : '' };
}

/** "Heart rate 118, highest 156 · 312 calories", or the half that was measured. */
export function heartLine({ average, highest, calories } = {}) {
    return [average ? `Heart rate ${average}${highest ? `, highest ${highest}` : ''}` : '', calories ? `${calories} calories` : ''].filter(Boolean).join(' · ');
}

/** Under the numbers on the finish screen. */
export const savedLine = ({ saved, other } = {}) => (other ? 'Already in Apple Health from another app'
    : saved ? 'Saved to Apple Health'
        : 'Not in Apple Health yet. Big Surf will try again.');

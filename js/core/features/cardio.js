// Walks, stairs and other workouts that another app, such as the watch, saved to Apple Health: which to show, and how - core/features/cardio.js
// Read from the phone each time (health-link.js), never stored, never counted as one of our workouts, never for the coach.

import { formatDuration, getDateString } from '../utils/date-helpers.js';
import { isCardioExercise } from './metrics/aggregators.js';
import { lastSetAt } from './health.js';
import { exercisesOf } from './history-view.js';

const MIN = 60_000;
const RIGHT_AFTER_MS = 15 * MIN;

/** By the kind HealthPlugin.swift gives: [one, several, icon]. */
const KINDS = {
    walk: ['Walk', 'walks', 'fa-person-walking'], outdoorWalk: ['Outdoor walk', 'outdoor walks', 'fa-person-walking'], indoorWalk: ['Indoor walk', 'indoor walks', 'fa-person-walking'],
    run: ['Run', 'runs', 'fa-person-running'], outdoorRun: ['Outdoor run', 'outdoor runs', 'fa-person-running'], indoorRun: ['Indoor run', 'indoor runs', 'fa-person-running'],
    ride: ['Bike ride', 'bike rides', 'fa-person-biking'], outdoorRide: ['Outdoor ride', 'outdoor rides', 'fa-person-biking'], indoorRide: ['Indoor ride', 'indoor rides', 'fa-person-biking'],
    hike: ['Hike', 'hikes', 'fa-person-hiking'], stairs: ['Stair stepper', 'stair stepper sessions', 'fa-stairs'], elliptical: ['Elliptical', 'elliptical sessions', 'fa-heart-pulse'],
    row: ['Rowing', 'rowing sessions', 'fa-heart-pulse'], swim: ['Swim', 'swims', 'fa-person-swimming'], intervals: ['Interval training', 'interval sessions', 'fa-heart-pulse'],
    jumpRope: ['Jump rope', 'jump rope sessions', 'fa-heart-pulse'], yoga: ['Yoga', 'yoga sessions', 'fa-heart-pulse'], pilates: ['Pilates', 'pilates sessions', 'fa-heart-pulse'],
    core: ['Core', 'core sessions', 'fa-heart-pulse'], strength: ['Strength training', 'strength sessions', 'fa-dumbbell'],
    sport: ['Sport', 'sport sessions', 'fa-heart-pulse'], other: ['Other workout', 'other workouts', 'fa-heart-pulse'],
};
const kindOf = (c) => KINDS[c.kind] || KINDS.other;
const isLifting = (c) => c.kind === 'strength';
const ms = (iso) => { const t = Date.parse(iso || ''); return Number.isFinite(t) ? t : null; };
const shared = (a, b) => Math.min(a.endsAt, b.endsAt) - Math.max(a.startsAt, b.startsAt);
const mostly = (a, b) => shared(a, b) >= 0.5 * (a.endsAt - a.startsAt);

/**
 * The ones to show: nothing that's in the log already, and nothing twice.
 * @param {Array<{id, kind, startsAt, endsAt, minutes, meters?, average?, calories?, from, watch}>} entries
 * @param {object[]} workouts - our history
 */
export function toShow(entries, workouts) {
    const ours = (workouts || []).filter((w) => !w.cancelledAt).map((w) => ({
        date: w.date, startsAt: w.isManual ? null : ms(w.startedAt), endsAt: ms(w.completedAt),
        cardio: exercisesOf(w).some(({ name, ex }) => isCardioExercise(name) && (ex.sets || []).some((s) => s?.completed || s?.reps)),
    }));
    const logged = (c) => ours.some((w) => {
        const lifting = isLifting(c) || c.kind === 'core';
        if (!lifting && !w.cardio) return false;
        // Typed in afterwards, or never finished: only its day is known.
        return w.startsAt && w.endsAt ? mostly(c, w) : lifting && w.date === getDateString(new Date(c.startsAt));
    });
    const out = [];
    // The watch first: when two apps saved the same walk, its copy stays.
    for (const c of [...entries].sort((a, b) => Number(b.watch) - Number(a.watch) || a.startsAt - b.startsAt)) {
        if (logged(c) || out.some((o) => mostly(c, o) || mostly(o, c))) continue;
        out.push(c);
    }
    return out.sort((a, b) => a.startsAt - b.startsAt);
}

/** "2 outdoor walks", "Stair stepper and core". */
function nameOf(parts) {
    if (parts.every((p) => p.kind === parts[0].kind)) return parts.length > 1 ? `${parts.length} ${kindOf(parts[0])[1]}` : kindOf(parts[0])[0];
    const names = [...new Set(parts.map((p) => kindOf(p)[0]))].map((n, i) => (i ? n.toLowerCase() : n));
    return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/** 4.1 mi, or km for people who lift in kg. '' when it wasn't measured. */
export function distanceOf(meters, unit) {
    const far = (Number(meters) || 0) / (unit === 'kg' ? 1000 : 1609.344);
    return far >= 0.05 ? { value: far.toFixed(1), word: unit === 'kg' ? 'km' : 'mi' } : null;
}
const sum = (parts, key) => parts.reduce((n, p) => n + (Number(p[key]) || 0), 0);

/** The workout it came right after, or null. */
function after(c, workouts) {
    return (workouts || []).find((w) => {
        const end = ms(w.completedAt);
        const from = lastSetAt(w) || end;
        return !w.cancelledAt && !w.isManual && end && c.startsAt >= from && c.startsAt <= end + RIGHT_AFTER_MS;
    }) || null;
}

/**
 * One line for a day's walks, and for things done back to back.
 * @returns {Array<{key, date, startedAt, name, icon, minutes, distance, after, parts}>} `date` and `startedAt` as a workout has them
 */
export function cardioLines(entries, workouts, { unit = 'lbs' } = {}) {
    const days = new Map();
    for (const c of toShow(entries, workouts)) {
        const date = getDateString(new Date(c.startsAt));
        days.set(date, [...(days.get(date) || []), c]);
    }
    return [...days].flatMap(([date, list]) => {
        const same = new Map();
        for (const c of list) same.set(c.kind, [...(same.get(c.kind) || []), c]);
        const groups = [];
        for (const group of [...same.values()].sort((a, b) => a[0].startsAt - b[0].startsAt)) {
            const before = groups.at(-1);
            if (group.length === 1 && before?.joins && group[0].startsAt - before.parts.at(-1).endsAt <= RIGHT_AFTER_MS) before.parts.push(group[0]);
            else groups.push({ parts: group, joins: group.length === 1 });
        }
        return groups.map(({ parts }) => {
            const far = distanceOf(sum(parts, 'meters'), unit);
            return {
                key: parts[0].id, date, startedAt: new Date(parts.at(-1).startsAt).toISOString(), name: nameOf(parts), icon: kindOf(parts.find((p) => p.kind !== 'core') || parts[0])[2],
                minutes: sum(parts, 'minutes'), distance: far ? `${far.value} ${far.word}` : '', after: after(parts[0], workouts), parts,
            };
        });
    });
}

/** Minutes of cardio in some lines. Lifting on the watch isn't cardio. */
export const cardioMinutes = (lines) => lines.reduce((n, l) => n + sum(l.parts.filter((p) => !isLifting(p)), 'minutes'), 0);
export const cardioDays = (lines) => new Set(lines.filter((l) => l.parts.some((p) => !isLifting(p))).map((l) => l.date)).size;

/** One of them in full: [[value, label]]. Only what was measured. */
export function numbersOf(c, unit) {
    const far = distanceOf(c.meters, unit);
    return [
        [formatDuration(c.minutes * 60), 'Time'],
        ...(far ? [[far.value, far.word === 'km' ? 'Kilometers' : 'Miles']] : []),
        ...(c.average ? [[String(c.average), 'Avg heart']] : []),
        ...(c.average && c.calories ? [[String(c.calories), 'Calories']] : []),
    ];
}
export const partName = (c) => kindOf(c)[0];

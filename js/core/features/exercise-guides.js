// Exercise guides — core/features/exercise-guides.js
//
// The animation, steps and common mistakes for a built-in exercise. They come
// from a licensed pack, so the text and the files live in Firebase and never in
// this repo (which is public):
//   exerciseGuides/_index  one read: every exercise's picture, clip and other names
//   exerciseGuides/<id>    one exercise's steps, mistakes and muscles
// Written by scripts/load-exercise-guides.mjs. Read-only here.
//
// The index is held in memory so a list can draw its pictures while rendering.
// Everything is optional: with no index the app looks and works as it did.

import { db, doc, getDoc, getDocFromCache } from '../data/firebase-config.js';
import { readWithCacheFallback } from '../data/offline.js';
import { makeSessionCache } from '../data/session-cache.js';
import { AppState } from '../utils/app-state.js';
import { exerciseNameMatches } from '../utils/workout-helpers.js';

const GUIDE_TTL_MS = 24 * 60 * 60 * 1000; // the content only changes when the loader runs
const cache = makeSessionCache({ ttlMs: GUIDE_TTL_MS });
let muscles = {}; // muscle → its picture's address
let index = null; // Map: lowercase exercise name → { id, name, still, thumb, clip, names }

const keyOf = (name) => String(name || '').trim().toLowerCase();

async function readGuideDoc(id) {
    const ref = doc(db, 'exerciseGuides', id);
    const snap = await readWithCacheFallback(() => getDoc(ref), () => getDocFromCache(ref));
    return snap.exists() ? snap.data() : null;
}

/**
 * One exercise's text: the phone's own copy when it has one, so the steps open at
 * once on gym signal. A newer copy is fetched behind it, for the next time.
 */
async function readGuideText(id, uid) {
    const ref = doc(db, 'exerciseGuides', id);
    const kept = await getDocFromCache(ref).catch(() => null);
    if (!kept?.exists()) return readGuideDoc(id);
    const started = cache.generation;
    getDoc(ref).then((snap) => { if (snap.exists() && cache.generation === started) cache.set(id, uid, snap.data()); }, () => { /* no signal: the kept copy stands */ });
    return kept.data();
}

/** Read the index once per session. Resolves false when there is none (or no signal yet). */
export async function loadGuideIndex() {
    const uid = AppState.currentUser?.uid;
    if (!uid) return false;
    try {
        const data = await cache.get('_index', uid, () => readGuideDoc('_index'));
        muscles = data?.muscles || {};
        index = new Map((data?.guides || []).map(g => [keyOf(g.name), g]));
        return index.size > 0;
    } catch {
        return false; // the pictures are an extra; the next call tries again
    }
}

/** What the index says about an exercise, or null. Sync, for use while rendering. */
export function guideFor(exerciseName) {
    return index?.get(keyOf(exerciseName)) || null;
}

// A picture that isn't loaded yet falls back to the nearest one that is.
const PICTURE_OF = { shoulders: ['front-shoulders', 'shoulders'], 'side-shoulders': ['side-shoulders', 'shoulders'], back: ['lats'] };
const PICTURE_OF_GROUP = { Chest: 'chest', Back: 'lats', Shoulders: 'shoulders', Arms: 'biceps', Legs: 'quads', Glutes: 'glutes', Core: 'abs' };

/** The figure with this muscle lit up, or null. */
export function musclePicture(key) {
    return (PICTURE_OF[key] || [key]).map(k => muscles[k]).find(Boolean) || null;
}

/** One figure for a body part ("Back"), or null. */
export const groupPicture = (group) => muscles[PICTURE_OF_GROUP[group]] || null;

/** One figure for a type of workout ("push"), its own once it's loaded, else a body part's. */
export const workoutTypePicture = (type, group) => muscles[`type-${type}`] || groupPicture(group);

/** Is there an index to look in yet? */
export function guidesLoaded() {
    return !!index?.size;
}

/** Does the search match one of the exercise's other names? ("DB chest fly" → Dumbbell Fly) */
export function guideNameMatches(exercise, search) {
    const guide = guideFor(typeof exercise === 'string' ? exercise : exercise?.name || exercise?.machine);
    return !!guide?.names?.some(n => exerciseNameMatches(n, search));
}

/**
 * Steps, mistakes and muscles for one exercise.
 * @returns {Promise<{steps: string[], mistakes: string[], works: string[], also: string[], clipNote: string|null}|null>}
 *   null when there is no guide. Rejects when it couldn't be read.
 */
export async function loadGuide(exerciseName) {
    const guide = guideFor(exerciseName);
    const uid = AppState.currentUser?.uid;
    if (!guide || !uid) return null;
    const d = await cache.get(guide.id, uid, () => readGuideText(guide.id, uid));
    return d && {
        steps: d.steps || [], mistakes: d.mistakes || [], works: d.works || [], also: d.also || [], clipNote: d.clipNote || null,
    };
}

/**
 * Fetch what these exercises need before anyone taps: the steps, and the still
 * picture that stands in while a clip loads.
 * @returns {Promise<boolean>} false when some couldn't be read, so ask again later
 */
export async function prepareGuides(exerciseNames) {
    if (!(await loadGuideIndex())) return false;
    const guides = [...new Set(exerciseNames.map(guideFor).filter(Boolean))];
    for (const g of guides) if (g.still && globalThis.Image) new globalThis.Image().src = g.still;
    const read = await Promise.allSettled(guides.map(g => loadGuide(g.name)));
    return read.every(r => r.status === 'fulfilled');
}

const asked = new Set(); // once each per launch

/** Fetch the pictures of these exercises once; service-worker.js keeps them for when there's no signal. */
export async function keepPictures(exerciseNames) {
    if (!globalThis.Image || !(await loadGuideIndex())) return;
    const guides = new Set(exerciseNames.map(guideFor).filter(Boolean));
    for (const src of [...guides].flatMap(g => [g.thumb, g.still])) {
        if (!src || asked.has(src)) continue;
        asked.add(src);
        new globalThis.Image().src = src;
    }
}

export function clearGuideCache() {
    cache.clear();
    index = null;
    muscles = {};
    asked.clear();
}

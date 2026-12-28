// One picture per type of workout — core/ui/workout-type-picture.js
//
// For a row in any list of workouts. Never one of its exercises (that looks like
// the exercise) and never an icon. workoutType() in features/history-view.js
// says which type a workout is.

import { workoutTypePicture } from '../features/exercise-guides.js';
import { WORKOUT_TYPES } from '../features/history-view.js';
import { escapeAttr } from './ui-helpers.js';

/** @param {string} type - from workoutType() */
export function workoutTypePicHtml(type) {
    const src = workoutTypePicture(type, WORKOUT_TYPES[type]?.like || '');
    return `<span class="workout-pic">${src
        ? `<img src="${escapeAttr(src)}" alt="" loading="lazy" decoding="async" draggable="false" width="72" height="72">`
        : `<i class="fas ${type === 'cardio' ? 'fa-heart-pulse' : 'fa-person'}" aria-hidden="true"></i>`}</span>`;
}

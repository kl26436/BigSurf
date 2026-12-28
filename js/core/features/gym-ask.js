// Which gym a starting workout is at, and whether the lift screen asks about
// it. Decides only; workout-session.js acts on the answer.
import { calculateDistance } from './location-service.js';
import { Config } from '../utils/config.js';

/** The person already closed the bar at (about) this spot. */
const isClosed = (coords, closed) => !!coords && (closed || []).some((p) =>
    calculateDistance(coords.latitude, coords.longitude, p.latitude, p.longitude) <= Config.GPS_CONFIDENT_MATCH_METERS);

/**
 * @param {{coords?: object|null, nearbyMatches?: object[]}} detected - detectLocation()'s result
 * @param {{hasSavedGyms?: boolean, closed?: object[], closedWithoutGps?: boolean}} known
 * @returns {{gym: object|null, ask: null|{kind: 'which'|'confirm', latitude?: number, longitude?: number}}}
 */
export function decideGym(
    { coords = null, nearbyMatches = [] } = {},
    { hasSavedGyms = false, closed = [], closedWithoutGps = false } = {}
) {
    const spot = coords ? { latitude: coords.latitude, longitude: coords.longitude } : {};
    const nearest = nearbyMatches[0];
    if (nearest) {
        // Farther than this it may be an unsaved gym next door to a saved one.
        const sure = nearest.distance <= Config.GPS_CONFIDENT_MATCH_METERS || isClosed(coords, closed);
        return { gym: nearest, ask: sure ? null : { kind: 'confirm', ...spot } };
    }
    if (coords) return { gym: null, ask: isClosed(coords, closed) ? null : { kind: 'which', ...spot } };
    return { gym: null, ask: closedWithoutGps && !hasSavedGyms ? null : { kind: 'which' } };
}

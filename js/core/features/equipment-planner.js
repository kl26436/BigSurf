// Equipment Planner Module - core/features/equipment-planner.js
// Pure logic for equipment-based workout planning (Phase 16)
// No DOM or Firebase dependencies — receives data, returns results.

/**
 * Get all equipment available at a specific location.
 *
 * Phase 8b step 4: matches id-first — an equipment doc is "at" this gym if its
 * stable `locationIds[]` includes `locationId`, OR (fallback) its legacy
 * `locations[]` names include `locationName`. The union means no equipment is
 * missed while the id backfill is only partial: id-stamped docs match by id,
 * not-yet-stamped docs still match by name. `locationId` is optional — a caller
 * with only a name behaves exactly as before.
 *
 * @param {Array} allEquipment - All user equipment documents
 * @param {string} locationName - Name of the gym/location
 * @param {string|null} [locationId] - Stable location doc id (preferred)
 * @returns {Array} Equipment items at this location
 */
export function getEquipmentAtLocation(allEquipment, locationName, locationId = null) {
    if (!allEquipment || (!locationName && !locationId)) return [];

    return allEquipment.filter(eq => {
        if (locationId && Array.isArray(eq.locationIds) && eq.locationIds.includes(locationId)) {
            return true;
        }
        return !!locationName && Array.isArray(eq.locations) && eq.locations.includes(locationName);
    });
}

/**
 * Get unique exercise names available from a set of equipment.
 *
 * @param {Array} locationEquipment - Equipment at a location (from getEquipmentAtLocation)
 * @returns {Set<string>} Unique exercise names
 */
export function getExercisesAtLocation(locationEquipment) {
    if (!locationEquipment || locationEquipment.length === 0) return new Set();

    const exercises = new Set();
    for (const eq of locationEquipment) {
        if (eq.exerciseTypes && Array.isArray(eq.exerciseTypes)) {
            for (const name of eq.exerciseTypes) {
                exercises.add(name);
            }
        }
    }
    return exercises;
}

/**
 * Rank exercises available at a location for the "Suggested for this gym" section.
 * Previously-used exercises appear first, then remaining available exercises alphabetically.
 *
 * @param {Set<string>} availableExerciseNames - Exercise names available at the location
 * @param {Array} recentExercises - User's recently/most-used exercises (objects with `name`)
 * @param {Array} exerciseLibrary - Full exercise library (objects with `name`, `bodyPart`, etc.)
 * @returns {Array} Ranked exercise objects with `usedBefore` flag
 */
export function rankExercisesForLocation(availableExerciseNames, recentExercises, exerciseLibrary) {
    if (!availableExerciseNames || availableExerciseNames.size === 0) return [];

    const recentNames = new Set(
        (recentExercises || []).map(ex => ex.name || ex.machine)
    );

    // Build lookup from exercise library
    const libraryByName = new Map();
    for (const ex of (exerciseLibrary || [])) {
        const name = ex.name || ex.machine;
        if (name && availableExerciseNames.has(name)) {
            libraryByName.set(name, ex);
        }
    }

    const used = [];
    const notUsed = [];

    for (const [name, exercise] of libraryByName) {
        if (recentNames.has(name)) {
            used.push({ ...exercise, usedBefore: true });
        } else {
            notUsed.push({ ...exercise, usedBefore: false });
        }
    }

    // Sort each group alphabetically by name
    const byName = (a, b) => (a.name || a.machine || '').localeCompare(b.name || b.machine || '');
    used.sort(byName);
    notUsed.sort(byName);

    return [...used, ...notUsed];
}

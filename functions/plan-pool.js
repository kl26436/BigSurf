// The exercise pool for someone's own gym, from what the server just loaded.
// Where they usually train; before there's a history, their one saved gym;
// before that, the size they picked when the app asked.

const { buildPool } = require('./exercise-pool');
const { usualGym, gymLevel, EQUIPMENT_LEVELS } = require('./gym-profile');

/**
 * @param {object} data - plan-roll.js#loadPlanData
 * @param {{today:string, location?:string|null, gear?:string[]|null}} at - location: another gym than the usual · gear: told just now, before it's saved
 * @returns {{location:string|null, level:string, pool:Array}}
 */
function poolFor(data, { today, location: at = null, gear = null }) {
    const places = data.locations || [];
    const location = at || usualGym(data.workouts, { today }) || (places.length === 1 ? places[0].name : null);
    const asked = data.plan?.answers?.gymLevel;
    const mapped = location ? data.equipment.filter(e => (e.locations || []).includes(location)).length : 0;
    const level = !location && EQUIPMENT_LEVELS.includes(asked) ? asked : gymLevel(places.find(l => l.name === location), mapped);
    return { location, level, pool: buildPool({ library: data.library, equipment: data.equipment, location, level, workouts: data.workouts, gear: gear || data.plan?.answers?.gear || [] }) };
}

module.exports = { poolFor };

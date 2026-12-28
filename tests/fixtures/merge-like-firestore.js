// How Firestore writes over a saved document, for the in-memory stand-ins.
// `merge` goes into maps, so a key that isn't in the new data stays (an empty
// map does replace). `mergeFields` replaces each named field whole.

const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

function mergeMaps(old, data) {
    const out = { ...old };
    for (const [k, v] of Object.entries(data)) out[k] = isMap(v) && isMap(old[k]) && Object.keys(v).length ? mergeMaps(old[k], v) : v;
    return out;
}

/** @param {object|undefined} old @param {object} data @param {{merge?: boolean, mergeFields?: string[]}} [opts] */
export function written(old, data, opts) {
    if (opts?.mergeFields) return { ...(old || {}), ...Object.fromEntries(opts.mergeFields.map(f => [f, data[f]])) };
    return opts?.merge ? mergeMaps(old || {}, data) : data;
}

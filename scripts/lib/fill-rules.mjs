// What fill-test-copy.mjs takes along and what it leaves behind. Pure, so it can be tested.

/** Lists every account reads. No account data in any of them. */
export const SHARED = ['exercises', 'workouts', 'equipmentCatalog', 'exerciseGuides'];
export const GUIDE_FILES = 'exercise-media/';

// Under users/{uid}: sign-ins to other services, addresses of real phones, spend counters.
const LEFT_OUT = [/^integrations(\/|$)/, /^push_subscriptions(\/|$)/, /^device_tokens(\/|$)/, /^preferences\/aiRateLimits$/];

/** Does this users/{uid}/… collection or document go along? */
export function keepsPath(path) {
    const inside = path.split('/').slice(2).join('/');
    return !LEFT_OUT.some((re) => re.test(inside));
}

/**
 * The copied accounts are in, and everyone else asks first, as on live: the test
 * site is on the web too, with a coach that costs money. A switch already set there
 * stays as it is, and without the admin's account nobody could answer, so then it's open.
 * @returns {Array<[string, object]>} [path, data]
 */
export function accessFor(people, { admin, hasSetting, now = new Date() }) {
    const docs = people.map(({ uid, email, displayName }) => [`access/${uid}`, {
        status: 'in', name: displayName || '', email: email || '', letInAt: now.toISOString(),
    }]);
    if (!hasSetting && people.some((p) => p.uid === admin)) docs.push(['appSettings/access', { askFirst: true }]);
    return docs;
}

/**
 * A document's data with links into live storage pointed at the test copy's.
 * Dates and other Firestore values pass through untouched; `ref` turns a link to
 * another document into one inside the test copy (null = not a document link).
 */
export function forTestCopy(value, { from, to, ref = () => null }) {
    const walk = (v) => {
        if (typeof v === 'string') return v.split(from).join(to);
        if (Array.isArray(v)) return v.map(walk);
        if (!v || typeof v !== 'object') return v;
        const link = ref(v);
        if (link) return link;
        if (Object.getPrototypeOf(v) !== Object.prototype) return v;
        return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    };
    return walk(value);
}

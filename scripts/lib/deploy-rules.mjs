// May this deploy go ahead? Pure, so it can be tested.

/**
 * @param {{project: string, target: string, live: string, test: string|null,
 *   goAhead?: string, head?: string}} d - target: the guard's word from
 *   firebase.json ('prod' and 'dev' are the two sites)
 * @returns {string|null} why not, or null when it's fine
 */
export function whyNotDeploy({ project, target, live, test, goAhead = '', head = '' }) {
    if (!test) return null; // no test copy yet: everything works as before
    if (project === test) {
        return target === 'prod' ? 'The live site\'s settings can\'t go to the test copy. Use hosting:dev.' : null;
    }
    if (project !== live) return `Unknown project "${project}". Deploys go to ${test} (test) or ${live} (live).`;
    if (target === 'dev') return `hosting:dev belongs to the test copy now. Leave out --project, or run: firebase use ${test}`;
    if (goAhead && head && goAhead === head) return null;
    return `This would change the LIVE app. If that's what you want: node scripts/deploy-live.mjs ${target === 'prod' ? 'hosting' : target}`;
}

const PARTS = [
    [/^hosting$/, () => 'hosting:prod'],
    [/^functions(:[A-Za-z0-9]+)?$/, (p) => p],
    [/^(firestore|firestore:rules|firestore:indexes|storage)$/, (p) => p],
];

/** "hosting" → "hosting:prod" for `firebase deploy --only`; null when it isn't something we deploy. */
export function onlyFor(part) {
    const hit = PARTS.find(([re]) => re.test(part));
    return hit ? hit[1](part) : null;
}

/** Is a site's version.json this exact commit? ("a1b2c3d+" had uncommitted edits, so no.) */
export function sameBuild(build, head) {
    return !!build && build.length >= 7 && head.startsWith(build);
}

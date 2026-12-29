// What connect-test-copy.mjs accepts and writes. Pure, so it can be tested.

/** Why this can't be the test copy's project, or null when it can. */
export function whyNotConnect(id, live) {
    if (id === live) return 'That is the live project. The test copy has to be a different one.';
    if (id === 'bigsurf-dev') return 'bigsurf-dev, with a dash, is the old dev site. It belongs to the live project. The test copy\'s ID is in its Project settings.';
    if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(id)) return 'Usage: node scripts/connect-test-copy.mjs <project-id>, the id from the Firebase console.';
    return null;
}

/** .firebaserc with the test copy as the default, and live only by name. */
export function connectedRc(rc, test, live) {
    return {
        ...rc,
        projects: { default: test, test, live },
        targets: {
            ...rc.targets,
            [test]: { hosting: { dev: [test] } },
        },
    };
}

const KEYS = ['apiKey', 'authDomain', 'projectId', 'storageBucket', 'messagingSenderId', 'appId'];

/** js/core/data/test-copy.js. `domain`: an address of our own for it, if it has one. */
export function testCopyFile({ site, domain, config, vapidPublicKey }) {
    const line = (k, v, pad) => `${pad}${k}: ${`'${String(v).replace(/[\\']/g, '\\$&')}'`},\n`;
    return `// The test copy: its own Firebase project, so trying something can't touch real data.
// Written by scripts/connect-test-copy.mjs, don't edit by hand. null = not connected
// yet, and every address uses the live project, as it always did.
export const TEST_COPY = {
${line('site', site, '    ')}${domain ? line('domain', domain, '    ') : ''}${line('vapidPublicKey', vapidPublicKey, '    ')}    config: {
${KEYS.map((k) => line(k, config[k], '        ')).join('')}    },
};
`;
}

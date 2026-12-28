// What connect-test-copy.mjs writes. Pure, so it can be tested.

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

/** js/core/data/test-copy.js */
export function testCopyFile({ site, config, vapidPublicKey }) {
    const line = (k, v, pad) => `${pad}${k}: ${`'${String(v).replace(/[\\']/g, '\\$&')}'`},\n`;
    return `// The test copy: its own Firebase project, so trying something can't touch real data.
// Written by scripts/connect-test-copy.mjs, don't edit by hand. null = not connected
// yet, and every address uses the live project, as it always did.
export const TEST_COPY = {
${line('site', site, '    ')}${line('vapidPublicKey', vapidPublicKey, '    ')}    config: {
${KEYS.map((k) => line(k, config[k], '        ')).join('')}    },
};
`;
}

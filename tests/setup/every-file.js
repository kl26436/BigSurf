// Runs for every test file. App code loads some modules on the go without
// waiting for them (a page's code after a tap, say). On a busy PC a file could
// end with one still loading, and Vitest then fails the whole run with
// "Cannot load ... after the environment was torn down", though every test
// passed (Dec 2026). So a file ends when what it started has loaded.

import { afterAll, vi } from 'vitest';

afterAll(() => vi.dynamicImportSettled(), 60000);

// vi.waitFor gives up after 1 second. The first tap in a file also loads the
// code behind it, which takes most of that on a quiet PC and more on a busy one
// (Dec 2026: "+ on a picture"). A wait that doesn't name its own limit gets 10
// seconds; it still ends the moment the check passes.
const waitFor = vi.waitFor;
vi.waitFor = (check, options = {}) => waitFor(check,
    typeof options === 'number' ? options : { timeout: 10000, ...options });

// jsdom has no scrolling. The lift screen scrolls a frame after it's drawn,
// which some files now live long enough to see.
if (typeof Element !== 'undefined') Element.prototype.scrollIntoView ||= () => {};

// Tests check the live setup. jsdom's address is http://localhost, which is the
// test copy once one is connected (js/core/data/firebase-projects.js).
vi.mock('../../js/core/data/test-copy.js', () => ({ TEST_COPY: null }));

// Runs for every test file. App code loads some modules on the go without
// waiting for them (a page's code after a tap, say). On a busy PC a file could
// end with one still loading, and Vitest then fails the whole run with
// "Cannot load ... after the environment was torn down", though every test
// passed (Dec 2026). So a file ends when what it started has loaded.

import { afterAll, vi } from 'vitest';

afterAll(() => vi.dynamicImportSettled(), 60000);

// jsdom has no scrolling. The lift screen scrolls a frame after it's drawn,
// which some files now live long enough to see.
if (typeof Element !== 'undefined') Element.prototype.scrollIntoView ||= () => {};

// Tests check the live setup. jsdom's address is http://localhost, which is the
// test copy once one is connected (js/core/data/firebase-projects.js).
vi.mock('../../js/core/data/test-copy.js', () => ({ TEST_COPY: null }));

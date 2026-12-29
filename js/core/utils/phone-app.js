// The iPhone app's own abilities (phone/src/phone.js), or null in a browser.

/** The website, for what only lives there: the terms, the video page, Withings' way back. */
export const WEBSITE = 'https://bigsurf.fit';

export const phoneApp = () => globalThis.phoneApp || null;

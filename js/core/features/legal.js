// Who runs Big Surf, which terms people agree to, and where the pages are.
// Pure. The one place for all of it: a new owner, date or address is one edit.

/** Goes in the release of claims and on the pages. Changing it changes who people agreed with: give START_DATE a new date too, so everyone is asked again. */
export const OWNER = 'the creator of Big Surf';
export const SUPPORT_EMAIL = 'support@bigsurf.fit';
/** For letters, on the pages. null until there's a PO box. */
export const ADDRESS = null;
/** Apple wants one beside the name, address and email. null until the App Store: the web version doesn't need it. */
export const PHONE = null;
/** Is the iPhone app out? Then the policy says what Apple tells it about someone's age. */
export const IPHONE_APP = false;

/** 'YYYY-MM-DD', the day the pages went live, or null while the text isn't final. A new date asks everyone to agree again. */
export const START_DATE = '2027-01-02';

/** Which wording of the coach question they answered. Only a record: the newest answer counts, whatever its version. */
export const COACH_VERSION = 'coach-2026-12-29';

export const PAGES = { terms: '/terms', privacy: '/privacy', health: '/health-data', support: '/support' };

/** 16 and 17 agree to the same pages in other words, so turning 18 asks again. functions/age.js knows them by "teen-". */
export const termsVersion = (start = START_DATE, { teen = false } = {}) => (teen ? 'teen-' : '') + (start ? `terms-${start}` : 'draft');

/** The test copy's address and a local server show the terms before they're final, to try them. */
export function isTryOut({ protocol = '', hostname = '' } = globalThis.location || {}) {
    return protocol === 'http:' || hostname === 'dev.bigsurf.fit';
}

/** Are people asked to agree, and shown the links? */
export const legalIsOn = (where, start = START_DATE) => Boolean(start) || isTryOut(where);

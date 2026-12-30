// The iPhone app's own abilities (phone/src/phone.js), or null in a browser.

/** The website, for what only lives there: the terms, the video page, Withings' way back. */
export const WEBSITE = 'https://bigsurf.fit';

export const phoneApp = () => globalThis.phoneApp || null;

/**
 * A tap on a link to someone else's page. In the iPhone app it opens over the app, with
 * "Done" to come back. In a browser, or an app from before that, the link does its own thing: a new tab.
 */
export function openOver(event, link) {
    const app = phoneApp();
    if (!app?.openPage) return;
    event.preventDefault();
    app.openPage(link.href).catch((error) => {
        console.error('❌ Opening a page failed:', error);
        window.open(link.href, '_blank', 'noopener');
    });
}
if (typeof window !== 'undefined') window.openOver = openOver;

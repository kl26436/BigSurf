// The front page (welcome/index.html): who gets sent there instead of the sign-in screen.
//
// Somebody opening bigsurf.fit in a browser tab, not signed in, has no idea what
// this is. The page tells them, and its "Open the app" button leads to /?app,
// which always means the app. Opened from the Home Screen icon it's always the
// app too. A first visit is sent on by the small script at the top of index.html,
// before the app loads; this is for everyone the app finds signed out.

export const FRONT_PAGE = '/welcome';

/**
 * @param {{pathname: string, search: string, hash: string}} place - window.location
 * @param {{installed: boolean, online: boolean}} how
 */
export const belongsOnFrontPage = ({ pathname, search, hash }, { installed, online }) =>
    !installed && online && pathname === '/' && !search && !hash;

/** Send a signed-out visitor to the front page. False when they should see the sign-in screen. */
export function goToFrontPage(win = window) {
    const installed = Boolean(win.matchMedia?.('(display-mode: standalone)').matches)
        || win.navigator.standalone === true || Boolean(win.Capacitor);
    if (!belongsOnFrontPage(win.location, { installed, online: win.navigator.onLine !== false })) return false;
    win.location.replace(FRONT_PAGE);
    return true;
}

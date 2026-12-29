/**
 * What Google's first answer to a sign-in says about the address it would return to.
 * A sign-in page means the address is allowed, its error page that it isn't.
 * @returns {'ok'|'refused'|'unclear'}
 */
export function signInAnswer(status, location) {
    if (status < 300 || status > 399 || !location) return 'unclear';
    const { hostname, pathname } = new URL(location, 'https://accounts.google.com');
    if (hostname !== 'accounts.google.com') return 'unclear';
    if (pathname.startsWith('/signin/oauth/error')) return 'refused';
    return /\/(signin\/identifier|ServiceLogin|InteractiveLogin)/.test(pathname) ? 'ok' : 'unclear';
}

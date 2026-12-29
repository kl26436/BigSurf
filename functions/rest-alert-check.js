// What a rest alert may ask for — functions/rest-alert-check.js
//
// Server-only (not mirrored). The app names the alert, says when, and where the
// phone's own push service is. Unchecked, someone could cancel another person's
// alert or have the server write to any address.

/** The push services browsers use: Chrome and Android, Safari, Firefox, Edge. */
const PUSH_HOST = /(^|\.)(fcm\.googleapis\.com|android\.googleapis\.com|push\.apple\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/;

function okSubscription(subscription) {
    try {
        const { protocol, hostname } = new URL(subscription.endpoint);
        return protocol === 'https:' && PUSH_HOST.test(hostname) && JSON.stringify(subscription).length < 4000;
    } catch { return false; }
}

/** The app names them rest_<uid>_<time>. */
const okRestId = (id, uid) => typeof id === 'string' && id.startsWith(`rest_${uid}_`) && /^[\w-]{1,200}$/.test(id);
const okDelay = (seconds) => typeof seconds === 'number' && seconds > 0 && seconds <= 3600;

/** An iPhone's or Android's own address, as Firebase gives it. */
const okDeviceToken = (token) => typeof token === 'string' && /^[\w:.-]{10,4096}$/.test(token);

module.exports = { okSubscription, okRestId, okDelay, okDeviceToken };

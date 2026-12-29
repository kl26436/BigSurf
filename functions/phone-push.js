// One message to every place a person gets them: the web app's push subscription and
// the iPhone app's token. Both live under users/{uid}, one of each, the latest wins.

const ICONS = { icon: '/assets/brand/web-192.png', badge: '/assets/brand/badge-96.png' };
const GONE = ['messaging/registration-token-not-registered', 'messaging/invalid-registration-token'];

/** The same message, as Firebase wants it for an iPhone. */
function forPhone(token, { title, body, tag, data }) {
    return {
        token,
        notification: { title, body },
        data: { url: String(data?.url || '/') },
        apns: { payload: { aps: { sound: 'default', ...(tag ? { 'thread-id': tag } : {}) } } },
    };
}

/**
 * @param {object} userRef - users/{uid}
 * @param {{title: string, body: string, tag?: string, data?: {url?: string}}} message
 * @param {{web: Function, app: Function}} send
 * @returns {Promise<number>} how many places took it. Throws only when every place failed.
 */
async function sendMessage(userRef, message, send) {
    const [web, app] = await Promise.all([
        userRef.collection('push_subscriptions').doc('current').get(),
        userRef.collection('device_tokens').doc('current').get(),
    ]);
    const subscription = web.exists ? web.data().subscription : null;
    const token = app.exists ? app.data().token : null;
    const jobs = [];
    if (subscription) jobs.push((async () => send.web(subscription, JSON.stringify({ ...message, ...ICONS })))());
    if (token) {
        jobs.push((async () => {
            try {
                await send.app(forPhone(token, message));
            } catch (e) {
                // The app was deleted, or they signed out: don't try this phone again.
                if (GONE.includes(e?.code)) await app.ref.delete();
                throw e;
            }
        })());
    }
    const done = await Promise.allSettled(jobs);
    const sent = done.filter((d) => d.status === 'fulfilled').length;
    if (jobs.length && !sent) throw done[0].reason;
    return sent;
}

module.exports = { sendMessage, forPhone };
